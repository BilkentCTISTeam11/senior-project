-- P3-3d: where the capture put a space before the user placed it by hand ({"x","z","rotationY"}; metres, radians). Written the
-- first time a placed, capture-managed space is moved manually, cleared when a capture layout places the space again. Additive:
-- a nullable column, no default, no backfill.

-- AlterTable
ALTER TABLE "home_spaces" ADD COLUMN     "scan_pose" JSONB;
