-- Reviewed manual rollback of 20261213110000_capture_judgements (OC-08 08b-1). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own transaction),
-- after a manual backup, on the target the owner named, and only AFTER the API code that enrols, claims or reads capture
-- judgements has been rolled back (deploy first, then this SQL): the runner of a newer API would fail on every tick.
--
-- What is lost: the judgements themselves (scores, flaw and advice codes, notes). They hold no personal data and no object
-- keys, and nothing outside this table points at them; the spend of every judge call stays in ai_calls (operation id
-- `judge-<id>`). Step 1 refuses while a row is PENDING under a live lease (a call may be in flight), unless acknowledged:
--   SET keyif.oc08_drop_leased_judgements = 'yes';

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse while a judgement may be in flight.
LOCK TABLE capture_judgements IN EXCLUSIVE MODE;
DO $$
DECLARE
  leased bigint;
BEGIN
  SELECT count(*) INTO leased FROM capture_judgements WHERE status = 'PENDING' AND lease_until > now();
  IF leased > 0 AND coalesce(current_setting('keyif.oc08_drop_leased_judgements', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'capture_judgements rollback refused: % row(s) under a live lease; stop the API first or SET keyif.oc08_drop_leased_judgements = ''yes''', leased;
  END IF;
END $$;

-- Step 2: drop the table (its indexes and foreign keys go with it), then its enums.
DROP TABLE capture_judgements;
DROP TYPE "CaptureJudgementSkipReason";
DROP TYPE "CaptureJudgementStatus";
DROP TYPE "CaptureJudgementTrigger";

-- Step 3: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261213110000_capture_judgements';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261213110000_capture_judgements' -> 0;
--         SELECT to_regclass('public.capture_judgements') -> NULL.
