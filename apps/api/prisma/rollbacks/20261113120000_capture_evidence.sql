-- Reviewed manual rollback of 20261113120000_capture_evidence (OC-05). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session (psql -1 is not needed: the file holds
-- its own transaction), after a manual backup, on the target the owner named, and only AFTER the API code that writes or
-- reads capture evidence has been rolled back (deploy first, then this SQL).
--
-- Step 1 refuses while any capture_evidence row is not purged: its photos may still be in the evidence bucket, and
-- without the row nothing would ever delete them. Let the sweep finish first (expire the sets, wait for purged_at):
--   SELECT count(*) FROM capture_evidence WHERE purged_at IS NULL;   -- must be 0
-- Purged rows (records without frames) are dropped with the table.
--
-- Step 2 refuses while OBJECT_CAPTURE consent rows exist, because the older API cannot read a consent type it does not
-- know (GET /users/me would fail for that user). They are deleted only when acknowledged in the same session:
--   SET keyif.oc05_drop_object_capture_consents = 'yes';
-- PostgreSQL cannot drop an enum value, so Step 3 rebuilds "ConsentType" without OBJECT_CAPTURE.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse while evidence objects may exist.
LOCK TABLE capture_evidence IN EXCLUSIVE MODE;
DO $$
DECLARE
  live bigint;
BEGIN
  SELECT count(*) INTO live FROM capture_evidence WHERE purged_at IS NULL;
  IF live > 0 THEN
    RAISE EXCEPTION 'capture_evidence rollback refused: % unpurged row(s); let the sweep delete their objects first', live;
  END IF;
END $$;

-- Step 2: refuse (or, acknowledged, delete) OBJECT_CAPTURE consent rows.
DO $$
DECLARE
  consents bigint;
BEGIN
  SELECT count(*) INTO consents FROM user_consents WHERE type::text = 'OBJECT_CAPTURE';
  IF consents > 0 AND coalesce(current_setting('keyif.oc05_drop_object_capture_consents', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'capture_evidence rollback refused: % OBJECT_CAPTURE consent row(s); SET keyif.oc05_drop_object_capture_consents = ''yes'' to delete them', consents;
  END IF;
  DELETE FROM user_consents WHERE type::text = 'OBJECT_CAPTURE';
END $$;

-- Step 3: drop the table, then rebuild the enum without the value (user_consents.type is its only column).
DROP TABLE capture_evidence;
ALTER TYPE "ConsentType" RENAME TO "ConsentType_oc05_old";
CREATE TYPE "ConsentType" AS ENUM ('PRIVACY', 'CAPTURE', 'CAMERA', 'MARKETING');
ALTER TABLE user_consents ALTER COLUMN "type" TYPE "ConsentType" USING ("type"::text::"ConsentType");
DROP TYPE "ConsentType_oc05_old";

-- Step 4: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261113120000_capture_evidence';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261113120000_capture_evidence' -> 0;
--         SELECT to_regclass('public.capture_evidence') -> NULL.
