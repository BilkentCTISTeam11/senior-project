-- Reviewed manual rollback of 20261118120000_home_exterior (P3-9 S5). NOT a Prisma migration: it lives outside prisma/migrations and is never applied automatically.
-- Run after a manual backup, on the target the owner named, and only AFTER the API code that reads or writes this column is rolled back. The column holds only the user's exterior display settings (roof, facade, ground, plot); dropping it loses them, the home itself and its rooms are untouched and show the derived defaults again.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "homes" DROP COLUMN IF EXISTS "exterior";
-- Forget the migration in the SAME transaction (what `prisma migrate resolve --rolled-back` does, plus deleting the row), otherwise a later
-- `prisma migrate deploy` thinks it is applied and never adds the column again.
DELETE FROM _prisma_migrations WHERE migration_name = '20261118120000_home_exterior';
COMMIT;
