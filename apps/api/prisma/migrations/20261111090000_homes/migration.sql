-- P3-0 home model (docs/tasks/mobile/P3-0-home-model.md §3-§4). Additive: two enums, four tables, designs.home_id.
-- Backfill (insert-only): every non-template room with an owner, deleted ones included, becomes a one-room home with one
-- level ("Zemin kat", sort_order 0, elevation 0) and one ROOM space with the identity transform. homes.id, home_levels.id
-- and home_spaces.id all reuse rooms.id (ids are opaque; each table has its own primary key). Designs take the home of
-- their room's space. Rooms with user_id NULL that are not templates (legacy orphans) get no home; their designs keep
-- home_id NULL. A final DO block aborts the migration when the counts do not match.
SET LOCAL lock_timeout = '10s';

-- CreateEnum
CREATE TYPE "SpaceKind" AS ENUM ('ROOM', 'CORRIDOR', 'STAIR_HALL', 'OUTDOOR', 'OTHER');

-- CreateEnum
CREATE TYPE "ConnectionKind" AS ENUM ('DOOR', 'OPENING', 'STAIR', 'RAMP', 'LIFT');

-- AlterTable
ALTER TABLE "designs" ADD COLUMN     "home_id" TEXT;

-- CreateTable
CREATE TABLE "homes" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "homes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "home_levels" (
    "id" TEXT NOT NULL,
    "home_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "elevation" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "home_levels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "home_spaces" (
    "id" TEXT NOT NULL,
    "home_id" TEXT NOT NULL,
    "level_id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "kind" "SpaceKind" NOT NULL DEFAULT 'ROOM',
    "room_type" "RoomType",
    "x" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "z" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rotation_y" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "elevation" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "home_spaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "home_connections" (
    "id" TEXT NOT NULL,
    "home_id" TEXT NOT NULL,
    "kind" "ConnectionKind" NOT NULL,
    "space_a_id" TEXT NOT NULL,
    "space_b_id" TEXT,
    "opening_a_id" TEXT,
    "opening_b_id" TEXT,
    "stale" BOOLEAN NOT NULL DEFAULT false,
    "params" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "home_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "homes_user_id_idx" ON "homes"("user_id");

-- CreateIndex
CREATE INDEX "home_levels_home_id_idx" ON "home_levels"("home_id");

-- CreateIndex
CREATE UNIQUE INDEX "home_spaces_room_id_key" ON "home_spaces"("room_id");

-- CreateIndex
CREATE INDEX "home_spaces_home_id_idx" ON "home_spaces"("home_id");

-- CreateIndex
CREATE INDEX "home_spaces_level_id_idx" ON "home_spaces"("level_id");

-- CreateIndex
CREATE INDEX "home_connections_home_id_idx" ON "home_connections"("home_id");

-- CreateIndex
CREATE INDEX "home_connections_space_a_id_idx" ON "home_connections"("space_a_id");

-- CreateIndex
CREATE INDEX "home_connections_space_b_id_idx" ON "home_connections"("space_b_id");

-- CreateIndex
CREATE INDEX "designs_home_id_idx" ON "designs"("home_id");

-- AddForeignKey
ALTER TABLE "designs" ADD CONSTRAINT "designs_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "homes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "homes" ADD CONSTRAINT "homes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_levels" ADD CONSTRAINT "home_levels_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "homes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_spaces" ADD CONSTRAINT "home_spaces_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "homes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_spaces" ADD CONSTRAINT "home_spaces_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "home_levels"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_spaces" ADD CONSTRAINT "home_spaces_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_connections" ADD CONSTRAINT "home_connections_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "homes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_connections" ADD CONSTRAINT "home_connections_space_a_id_fkey" FOREIGN KEY ("space_a_id") REFERENCES "home_spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "home_connections" ADD CONSTRAINT "home_connections_space_b_id_fkey" FOREIGN KEY ("space_b_id") REFERENCES "home_spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backstop for the service rule "each opening belongs to at most one connection" (P3-0 §3).
CREATE UNIQUE INDEX "home_connections_space_a_opening_a_key" ON "home_connections"("space_a_id", "opening_a_id") WHERE "opening_a_id" IS NOT NULL;
CREATE UNIQUE INDEX "home_connections_space_b_opening_b_key" ON "home_connections"("space_b_id", "opening_b_id") WHERE "opening_b_id" IS NOT NULL;

-- Backfill: one home, one level and one space per in-scope room (ids reuse rooms.id).
INSERT INTO "homes" ("id", "user_id", "name", "created_at", "updated_at", "deleted_at")
SELECT r."id", r."user_id", NULL, r."created_at", r."updated_at", r."deleted_at"
  FROM "rooms" r
 WHERE r."is_template" = false AND r."user_id" IS NOT NULL;

INSERT INTO "home_levels" ("id", "home_id", "name", "sort_order", "elevation", "created_at", "updated_at")
SELECT r."id", r."id", 'Zemin kat', 0, 0, r."created_at", r."updated_at"
  FROM "rooms" r
 WHERE r."is_template" = false AND r."user_id" IS NOT NULL;

INSERT INTO "home_spaces" ("id", "home_id", "level_id", "room_id", "kind", "room_type", "x", "z", "rotation_y", "elevation", "created_at", "updated_at")
SELECT r."id", r."id", r."id", r."id", 'ROOM', NULL, 0, 0, 0, 0, r."created_at", r."updated_at"
  FROM "rooms" r
 WHERE r."is_template" = false AND r."user_id" IS NOT NULL;

UPDATE "designs" d SET "home_id" = s."home_id" FROM "home_spaces" s WHERE s."room_id" = d."room_id";

-- Assertion: abort (and roll the whole migration back) on any mismatch.
DO $$
DECLARE
  in_scope integer;
  spaces integer;
  unlinked integer;
BEGIN
  SELECT count(*) INTO in_scope FROM "rooms" WHERE "is_template" = false AND "user_id" IS NOT NULL;
  SELECT count(*) INTO spaces FROM "home_spaces";
  IF spaces <> in_scope THEN
    RAISE EXCEPTION 'homes backfill: % spaces for % in-scope rooms', spaces, in_scope;
  END IF;
  SELECT count(*) INTO unlinked FROM "designs" d JOIN "rooms" r ON r."id" = d."room_id"
   WHERE r."user_id" IS NOT NULL AND d."home_id" IS NULL;
  IF unlinked > 0 THEN
    RAISE EXCEPTION 'homes backfill: % design(s) of owned rooms have no home_id', unlinked;
  END IF;
END
$$;
