-- P3-8a buildings (docs/tasks/mobile/P3-8a-building-model.md §4, §8). Additive: three enums, four tables, one unique index on
-- home_levels (id, home_id) (the target of the composite foreign key of building_unit_levels), plan_definitions.building_quota,
-- two hand-written constraints (placement CHECK, partial unique unit number) and the premium building quota data.
-- Reviewed rollback: prisma/rollbacks/20261116120000_buildings.sql.
SET LOCAL lock_timeout = '10s';

-- CreateEnum
CREATE TYPE "BuildingKind" AS ENUM ('RESIDENTIAL', 'COMMERCIAL', 'MIXED', 'OTHER');

-- CreateEnum
CREATE TYPE "BuildingLevelKind" AS ENUM ('BASEMENT', 'SEMI_BASEMENT', 'GROUND', 'NORMAL', 'MEZZANINE', 'ROOF_FLOOR', 'TERRACE', 'ATTIC');

-- CreateEnum
CREATE TYPE "UnitKind" AS ENUM ('FLAT', 'SHOP', 'OFFICE', 'STORAGE', 'PARKING', 'COMMON', 'TECHNICAL', 'OTHER');

-- AlterTable
ALTER TABLE "plan_definitions" ADD COLUMN     "building_quota" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "buildings" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "block_name" TEXT,
    "kind" "BuildingKind" NOT NULL DEFAULT 'RESIDENTIAL',
    "north_angle" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "buildings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "building_levels" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "BuildingLevelKind" NOT NULL DEFAULT 'NORMAL',
    "sort_order" INTEGER NOT NULL,
    "elevation" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "building_levels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "building_units" (
    "home_id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "kind" "UnitKind" NOT NULL DEFAULT 'FLAT',
    "unit_no" TEXT,
    "bb_no" TEXT,
    "deed_gross_area" DOUBLE PRECISION,
    "bx" DOUBLE PRECISION,
    "bz" DOUBLE PRECISION,
    "b_rotation_y" DOUBLE PRECISION,
    "by" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "building_units_pkey" PRIMARY KEY ("home_id")
);

-- CreateTable
CREATE TABLE "building_unit_levels" (
    "home_level_id" TEXT NOT NULL,
    "home_id" TEXT NOT NULL,
    "building_level_id" TEXT NOT NULL,

    CONSTRAINT "building_unit_levels_pkey" PRIMARY KEY ("home_level_id")
);

-- CreateIndex
CREATE INDEX "buildings_user_id_idx" ON "buildings"("user_id");

-- CreateIndex
CREATE INDEX "building_levels_building_id_idx" ON "building_levels"("building_id");

-- CreateIndex
CREATE INDEX "building_units_building_id_idx" ON "building_units"("building_id");

-- CreateIndex
CREATE INDEX "building_unit_levels_building_level_id_idx" ON "building_unit_levels"("building_level_id");

-- CreateIndex
CREATE INDEX "building_unit_levels_home_id_idx" ON "building_unit_levels"("home_id");

-- CreateIndex
CREATE UNIQUE INDEX "building_unit_levels_home_level_id_home_id_key" ON "building_unit_levels"("home_level_id", "home_id");

-- CreateIndex
CREATE UNIQUE INDEX "home_levels_id_home_id_key" ON "home_levels"("id", "home_id");

-- AddForeignKey
ALTER TABLE "buildings" ADD CONSTRAINT "buildings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_levels" ADD CONSTRAINT "building_levels_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_units" ADD CONSTRAINT "building_units_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "homes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_units" ADD CONSTRAINT "building_units_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_unit_levels" ADD CONSTRAINT "building_unit_levels_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "building_units"("home_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_unit_levels" ADD CONSTRAINT "building_unit_levels_home_level_id_home_id_fkey" FOREIGN KEY ("home_level_id", "home_id") REFERENCES "home_levels"("id", "home_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_unit_levels" ADD CONSTRAINT "building_unit_levels_building_level_id_fkey" FOREIGN KEY ("building_level_id") REFERENCES "building_levels"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Placement is all or nothing: the home frame -> building frame transform is set as a whole or not at all.
ALTER TABLE "building_units" ADD CONSTRAINT "building_units_placement_all_or_none"
  CHECK (("bx" IS NULL AND "bz" IS NULL AND "b_rotation_y" IS NULL) OR ("bx" IS NOT NULL AND "bz" IS NOT NULL AND "b_rotation_y" IS NOT NULL));

-- A unit number is unique per building when set.
CREATE UNIQUE INDEX "building_units_building_id_unit_no_key" ON "building_units"("building_id", "unit_no") WHERE "unit_no" IS NOT NULL;

-- Owner decision 2026-11-14 (P3-8a §8): premium plans allow 3 buildings, the free plan none (the column default). Plan bootstrap
-- is create-only in production, so the existing rows are updated here.
UPDATE "plan_definitions" SET "building_quota" = 3
 WHERE "audience" = 'END_USER' AND "code" IN ('user_premium_monthly', 'user_premium_annual');
