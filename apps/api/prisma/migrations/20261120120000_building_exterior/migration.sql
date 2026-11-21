-- P3-8e S3 (docs/tasks/mobile/P3-8e-building-exterior.md section 4, owner approved 2026-11-16). Additive: one nullable jsonb column on buildings,
-- no default, no backfill, no index (it is read with the building row, never filtered on).
-- exterior: the BuildingExterior settings object ({v, wallThickness, roof, facade, ground, plot, entrance, doors, doorsDefault}, validated by
-- BuildingExteriorSchema of @keyif/scene-schema in the API, at most 8192 bytes); null = derived defaults. Display data only: no address, coordinates or
-- map data (the entrance is a point in the building's own plan frame). Written by PATCH /buildings/:id.
-- Reviewed rollback: prisma/rollbacks/20261120120000_building_exterior.sql.
SET LOCAL lock_timeout = '10s';

-- AlterTable
ALTER TABLE "buildings" ADD COLUMN "exterior" JSONB;
