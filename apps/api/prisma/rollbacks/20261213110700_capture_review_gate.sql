-- Reviewed manual rollback of 20261213110700_capture_review_gate (OC-11 part A). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own transaction),
-- after a manual backup, on the target the owner named. Restart the API after it: a process that has cached the old type's
-- OID fails its first query on capture_judgements until it reconnects.
--
-- ORDER: first set CAPTURE_REVIEW_GATE=off (every held scan is back in the admin's list at once; that is the gate's own
-- rollback and needs no SQL), then deploy the build before OC-11 part A, then run this file. An API of part A or later reads
-- the table and writes CONFIRM rows; an older API's Prisma client cannot read a CONFIRM row ("Value 'CONFIRM' not found in
-- enum"), so step 2 deletes them before the type is rebuilt.
--
-- WHAT IT LOSES: every hold (which lineage was held, the scores that counted, who pulled it in and when) and every
-- confirming judgement (scores, flaw and advice codes, notes; no personal data). The spend of each confirming call stays in
-- ai_calls (operation id `judge-<id>`). The admin's pull-in and decision audit rows stay (the audit log is append-only).
-- Step 1 refuses while a CONFIRM row is PENDING under a live lease (a call may be in flight), unless acknowledged:
--   SET keyif.oc11_drop_leased_confirms = 'yes';

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse while a confirming judgement may be in flight.
LOCK TABLE capture_judgements IN EXCLUSIVE MODE;
DO $$
DECLARE
  leased bigint;
BEGIN
  SELECT count(*) INTO leased FROM capture_judgements WHERE "trigger"::text = 'CONFIRM' AND status = 'PENDING' AND lease_until > now();
  IF leased > 0 AND coalesce(current_setting('keyif.oc11_drop_leased_confirms', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'capture_review_gate rollback refused: % confirming judgement(s) under a live lease; stop the API first or SET keyif.oc11_drop_leased_confirms = ''yes''', leased;
  END IF;
END $$;

-- Step 2: the table (its index and foreign keys go with it), then the rows that carry the value.
DROP TABLE capture_review_holds;
DELETE FROM capture_judgements WHERE "trigger"::text = 'CONFIRM';

-- Step 3: rebuild the enum without the value. `capture_judgements."trigger"` is the only column of the type; the partial
-- index capture_judgements_auto_key names the type in its predicate, so it is dropped and made again around the swap.
DROP INDEX "capture_judgements_auto_key";
ALTER TYPE "CaptureJudgementTrigger" RENAME TO "CaptureJudgementTrigger_oc11_old";
CREATE TYPE "CaptureJudgementTrigger" AS ENUM ('AUTO', 'ADMIN');
ALTER TABLE capture_judgements ALTER COLUMN "trigger" TYPE "CaptureJudgementTrigger" USING ("trigger"::text::"CaptureJudgementTrigger");
DROP TYPE "CaptureJudgementTrigger_oc11_old";
CREATE UNIQUE INDEX "capture_judgements_auto_key" ON "capture_judgements"("asset_id", "evidence_id", "prompt_version") WHERE "trigger" = 'AUTO';

-- Step 4: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261213110700_capture_review_gate';

COMMIT;
-- Verify: SELECT to_regclass('public.capture_review_holds') -> NULL;
--         SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'CaptureJudgementTrigger' AND e.enumlabel = 'CONFIRM' -> 0;
--         SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261213110700_capture_review_gate' -> 0.
