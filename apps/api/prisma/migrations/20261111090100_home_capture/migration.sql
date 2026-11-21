-- P3-2a multi-room capture (docs/tasks/mobile/P3-2-multi-room-capture.md §5.4). Additive only: an enum, columns with
-- constant defaults (no table rewrite on PostgreSQL >= 11; existing connections become USER, existing levels and spaces
-- are not capture-managed) and a unique index on a new, all-NULL column (Postgres allows many NULLs).

-- CreateEnum
CREATE TYPE "ConnectionSource" AS ENUM ('USER', 'CAPTURE');

-- AlterTable
ALTER TABLE "home_connections" ADD COLUMN     "source" "ConnectionSource" NOT NULL DEFAULT 'USER';

-- AlterTable
ALTER TABLE "home_levels" ADD COLUMN     "capture_managed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "home_spaces" ADD COLUMN     "capture_anchor_x" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "capture_anchor_z" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "capture_key" UUID,
ADD COLUMN     "capture_managed" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "home_spaces_capture_key_key" ON "home_spaces"("capture_key");
