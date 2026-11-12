-- P3-3a: server-side `placed` flag on home spaces (docs/tasks/mobile/P3-3-home-view.md §6 R1). Additive: a column with a
-- constant default (no table rewrite on PostgreSQL >= 11).

-- AlterTable
ALTER TABLE "home_spaces" ADD COLUMN     "placed" BOOLEAN NOT NULL DEFAULT true;

-- Best-effort backfill for rows saved before the flag: a live, capture-managed space sitting exactly at the home origin
-- on its level, in a home that has another live space, was an unplaced capture. A lone space is left placed, and so is the
-- earliest-created live space of its home (a legitimately placed first room at the origin).
UPDATE "home_spaces" s
SET "placed" = false
FROM "rooms" r
WHERE r."id" = s."room_id"
  AND r."deleted_at" IS NULL
  AND s."capture_managed"
  AND s."x" = 0 AND s."z" = 0 AND s."rotation_y" = 0 AND s."elevation" = 0
  AND EXISTS (
    SELECT 1 FROM "home_spaces" o
    JOIN "rooms" ro ON ro."id" = o."room_id" AND ro."deleted_at" IS NULL
    WHERE o."home_id" = s."home_id" AND o."id" <> s."id"
  )
  AND EXISTS (
    SELECT 1 FROM "home_spaces" e
    JOIN "rooms" re ON re."id" = e."room_id" AND re."deleted_at" IS NULL
    WHERE e."home_id" = s."home_id" AND e."id" <> s."id"
      AND (e."created_at" < s."created_at" OR (e."created_at" = s."created_at" AND e."id" < s."id"))
  );
