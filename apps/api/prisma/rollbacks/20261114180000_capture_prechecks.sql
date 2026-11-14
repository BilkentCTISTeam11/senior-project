-- Reviewed manual rollback of 20261114180000_capture_prechecks (OC-08c). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own transaction),
-- after a manual backup, on the target the owner named, and only AFTER the API code that writes or reads capture pre-checks
-- has been rolled back or CAPTURE_PRECHECK_ENABLED is false and no client reads GET .../capture-precheck (deploy first, then
-- this SQL): a newer API would answer 500 on that read.
--
-- What is lost: the stored answers of pre-checks (route, blockers, conditions, photo slots, a ratio). They hold no personal
-- data, no photo and no object key, and nothing outside this table points at them; the spend of every pre-check call stays in
-- ai_calls (operation id `precheck-<uuid>`), which is also what the daily cap counts.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: drop the table (its index and foreign keys go with it). It has no enum.
DROP TABLE capture_prechecks;

-- Step 2: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261114180000_capture_prechecks';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261114180000_capture_prechecks' -> 0;
--         SELECT to_regclass('public.capture_prechecks') -> NULL.
