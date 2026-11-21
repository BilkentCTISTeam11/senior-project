-- Reviewed manual rollback of 20261119120000_home_designs (P3-7 S1/S2). NOT a Prisma migration: it lives outside prisma/migrations and is never applied automatically.
-- Run after a manual backup, on the target the owner named, and only AFTER the API code that reads or writes home design sets is rolled back. It drops the sets (names and which designs belonged to them); the designs themselves, their scenes and rooms are untouched and become standalone designs again (they then count one quota unit each).
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "designs" DROP CONSTRAINT IF EXISTS "designs_home_design_id_home_id_fkey";
DROP INDEX IF EXISTS "designs_home_design_id_room_id_live_key";
ALTER TABLE "designs" DROP COLUMN IF EXISTS "home_design_id";
DROP TABLE IF EXISTS "home_designs";
-- Forget the migration in the SAME transaction (what `prisma migrate resolve --rolled-back` does, plus deleting the row), otherwise a later
-- `prisma migrate deploy` thinks it is applied and never adds the table again.
DELETE FROM _prisma_migrations WHERE migration_name = '20261119120000_home_designs';
COMMIT;
