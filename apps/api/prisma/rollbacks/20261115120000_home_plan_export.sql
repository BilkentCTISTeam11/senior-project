-- Reviewed manual rollback of 20261115120000_home_plan_export (P3-8c-1). NOT a Prisma migration: it lives outside prisma/migrations and is never applied automatically.
-- Run after a manual backup, on the target the owner named, and only AFTER the API code that reads or writes these columns is rolled back. The two columns hold only user estimates; dropping them loses those values.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "homes" DROP COLUMN IF EXISTS "outer_wall_thickness", DROP COLUMN IF EXISTS "north_angle";
-- Forget the migration in the SAME transaction (what `prisma migrate resolve --rolled-back` does, plus deleting the row), otherwise a later
-- `prisma migrate deploy` thinks it is applied and never adds the column again.
DELETE FROM _prisma_migrations WHERE migration_name = '20261115120000_home_plan_export';
COMMIT;
