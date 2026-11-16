-- P3-9 S5 (docs/tasks/mobile/P3-9-exterior-envelope.md §2.2, owner approved 2026-11-15). Additive: one nullable jsonb column on homes,
-- no default, no backfill, no index (it is read with the home row, never filtered on).
-- exterior: the HomeExterior settings object ({v, roof, facade, ground, plot, ...}, validated by HomeExteriorSchema of @keyif/scene-schema in the API,
-- at most 2048 bytes); null = derived defaults. Display data only: no address, coordinates or map data. Written by PATCH /homes/:id.
-- Reviewed rollback: prisma/rollbacks/20261118120000_home_exterior.sql.
SET LOCAL lock_timeout = '10s';

-- AlterTable
ALTER TABLE "homes" ADD COLUMN "exterior" JSONB;
