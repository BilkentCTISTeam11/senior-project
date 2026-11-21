-- P3-8c-1 plan export (docs/tasks/mobile/P3-8c-plan-export.md §4). Additive: two nullable columns on homes, no backfill.
-- outer_wall_thickness: metres, the user's estimate of the outer wall thickness (0.05..1.0, validated by the API).
-- north_angle: radians, the plan's north direction (set by a later step; read and written through PATCH /homes/:id).
-- Reviewed rollback: prisma/rollbacks/20261115120000_home_plan_export.sql.
SET LOCAL lock_timeout = '10s';

-- AlterTable
ALTER TABLE "homes" ADD COLUMN "outer_wall_thickness" DOUBLE PRECISION,
ADD COLUMN "north_angle" DOUBLE PRECISION;
