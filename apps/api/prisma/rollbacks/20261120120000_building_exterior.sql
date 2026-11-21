-- Reviewed manual rollback of 20261120120000_building_exterior (P3-8e S3). NOT a Prisma migration: it lives outside prisma/migrations and is never applied automatically.
-- Run after a manual backup, on the target the owner named, and only AFTER the API code that reads or writes this column is rolled back. The column holds only the user's building exterior display settings (roof, wall thickness, ground, plot, door answers, entrance point); dropping it loses them, the building, its units and the homes are untouched and show the derived defaults again.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "buildings" DROP COLUMN IF EXISTS "exterior";
-- Forget the migration in the SAME transaction (what `prisma migrate resolve --rolled-back` does, plus deleting the row), otherwise a later
-- `prisma migrate deploy` thinks it is applied and never adds the column again.
DELETE FROM _prisma_migrations WHERE migration_name = '20261120120000_building_exterior';
COMMIT;
