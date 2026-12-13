-- Reviewed manual rollback of 20261213110900_capture_refine_worker_lease (OC-11 slice 2a review fixes). NOT a Prisma
-- migration: it lives outside prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds
-- its own transaction), after a manual backup, on the target the owner named.
--
-- ORDER: the same switches as the rollback of 20261213110800_capture_refine (SCAN_REFINE_ENABLED=false on the worker,
-- CAPTURE_REFINE=off on the API), then deploy a build without these columns, then run this file. To remove the refinement
-- layer entirely, run this file FIRST and then prisma/rollbacks/20261213110800_capture_refine.sql.
--
-- WHAT IT LOSES: when each refine job started and its lease, and when a run made its first call (the vendor's daily count
-- then falls back to runs with a stored INSPECT step). A FINALISE on its third or fourth try is set back to two tries, so the
-- old worker sweep fails its child once it is lost again.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: the narrower try count of 20261213110800 (rows above it would refuse the old CHECK).
UPDATE capture_refine_runs SET worker_tries = 2 WHERE worker_tries > 2;
ALTER TABLE capture_refine_runs DROP CONSTRAINT capture_refine_runs_worker_lease_check;
ALTER TABLE capture_refine_runs DROP CONSTRAINT capture_refine_runs_counts_check;
ALTER TABLE capture_refine_runs ADD CONSTRAINT capture_refine_runs_counts_check CHECK (
    step >= 0 AND apply_steps >= 0 AND steps_applied BETWEEN 0 AND apply_steps AND call_failures BETWEEN 0 AND 2
    AND spent_micro_usd >= 0 AND worker_tries BETWEEN 0 AND 2);

-- Step 2: a worker wait whose enqueue never succeeded (worker_enqueued_at NULL) gets the time now, so the old build's
-- 35-minute rule still finds it.
UPDATE capture_refine_runs SET worker_enqueued_at = now() WHERE status = 'WORKER' AND worker_enqueued_at IS NULL;

-- Step 3: the columns.
ALTER TABLE capture_refine_runs DROP COLUMN worker_started_at, DROP COLUMN worker_lease_until, DROP COLUMN first_call_at;

-- Step 4: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261213110900_capture_refine_worker_lease';

COMMIT;
-- Verify: SELECT count(*) FROM information_schema.columns WHERE table_name = 'capture_refine_runs'
--           AND column_name IN ('worker_started_at', 'worker_lease_until', 'first_call_at') -> 0;
--         SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261213110900_capture_refine_worker_lease' -> 0.
