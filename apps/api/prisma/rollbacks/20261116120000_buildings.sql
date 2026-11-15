-- MUST run inside one transaction (psql -1 -f ...): the refusal guard and the drops are only atomic that way.
-- Reviewed rollback of 20261116120000_buildings (P3-8a). NOT a Prisma migration: it lives outside prisma/migrations and is never
-- applied automatically. Run after a manual backup, on the target the owner named, and only AFTER the API code that reads or writes
-- these tables is rolled back. It refuses while any building exists (names, unit numbers, deed areas and placements are user data);
-- delete the buildings deliberately first (the homes are never touched). The last statement deletes this migration's row from
-- _prisma_migrations (same transaction), otherwise a later deploy would think it is applied.
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "buildings") THEN
    RAISE EXCEPTION 'buildings rollback refused: % building(s) exist', (SELECT count(*) FROM "buildings");
  END IF;
END $$;
DROP TABLE "building_unit_levels";
DROP TABLE "building_units";
DROP TABLE "building_levels";
DROP TABLE "buildings";
DROP INDEX "home_levels_id_home_id_key";
ALTER TABLE "plan_definitions" DROP COLUMN "building_quota";
DROP TYPE "UnitKind";
DROP TYPE "BuildingLevelKind";
DROP TYPE "BuildingKind";
-- Forget the migration in the SAME transaction (psql -1), otherwise a later `prisma migrate deploy` thinks it is applied and never re-creates the tables.
DELETE FROM _prisma_migrations WHERE migration_name = '20261116120000_buildings';
