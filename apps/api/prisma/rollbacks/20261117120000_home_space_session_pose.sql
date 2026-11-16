-- Reviewed manual rollback of 20261117120000_home_space_session_pose (P3-5 5b S2). NOT a Prisma migration: it lives outside prisma/migrations and is never applied automatically.
-- Run after a manual backup, on the target the owner named, and only AFTER the API code that reads or writes this column is rolled back. The column holds only the pending session poses of unplaced rooms; dropping it loses them (the rooms stay unplaced and can be placed by hand).
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "home_spaces" DROP COLUMN IF EXISTS "session_pose";
-- Forget the migration in the SAME transaction (what `prisma migrate resolve --rolled-back` does, plus deleting the row), otherwise a later
-- `prisma migrate deploy` thinks it is applied and never adds the column again.
DELETE FROM _prisma_migrations WHERE migration_name = '20261117120000_home_space_session_pose';
COMMIT;
