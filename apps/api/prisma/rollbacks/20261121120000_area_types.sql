-- Reviewed manual rollback of 20261121120000_area_types (P3-2m). NOT a Prisma migration: it lives outside prisma/migrations and is
-- never applied automatically. Run in ONE psql session (the file holds its own transaction), after a manual backup, on the target the
-- owner named, and only AFTER the API code that writes or reads ENTRANCE/TERRACE/GARDEN/ARKIT has been rolled back (deploy first, then
-- this SQL).
--
-- PostgreSQL cannot drop an enum value, so Steps 3-4 rebuild "RoomType" and "RoomSource" without the new values.
--
-- Step 1 refuses while rooms that use the new values exist, because the older API cannot read them. Acknowledge in the same session:
--   SET keyif.p32m_drop_area_rows = 'yes';
-- Then (Step 2) ONLY rooms with source ARKIT (ARKit outlines: gardens, terraces) are DELETED (their home spaces, items and other child rows
-- cascade). A room of any other source whose space the user relabelled TERRACE or GARDEN (a scanned balcony, PATCH) is kept and relabelled
-- OUTDOOR (home_spaces.room_type -> 'OUTDOOR'); ENTRANCE keeps the room and loses only its function label (home_spaces.room_type -> NULL), and
-- ENTRANCE, TERRACE and GARDEN are removed from category room_types arrays. A room document whose zones carry roomType ENTRANCE is refused (clear them first).

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse unless acknowledged.
DO $$
DECLARE
  affected bigint;
  zoned bigint;
BEGIN
  SELECT count(*) INTO affected FROM rooms r WHERE r.source::text = 'ARKIT';
  IF affected > 0 AND coalesce(current_setting('keyif.p32m_drop_area_rows', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'area_types rollback refused: % ARKit outline room(s) would be deleted; SET keyif.p32m_drop_area_rows = ''yes'' to delete them', affected;
  END IF;
  SELECT count(*) INTO zoned FROM rooms WHERE document::text LIKE '%"roomType":"ENTRANCE"%' OR document::text LIKE '%"roomType": "ENTRANCE"%';
  IF zoned > 0 THEN
    RAISE EXCEPTION 'area_types rollback refused: % room document(s) have a zone with roomType ENTRANCE; clear those zone labels first', zoned;
  END IF;
END $$;

-- Step 2: delete the ARKit outline rooms (cascade), relabel the other terraces/gardens OUTDOOR, unlabel entrances, strip the values from category arrays.
DELETE FROM rooms r WHERE r.source::text = 'ARKIT';
UPDATE home_spaces SET room_type = 'OUTDOOR' WHERE room_type::text IN ('TERRACE', 'GARDEN');
UPDATE home_spaces SET room_type = NULL WHERE room_type::text = 'ENTRANCE';
UPDATE categories SET room_types = ARRAY(SELECT x FROM unnest(room_types) AS x WHERE x::text NOT IN ('ENTRANCE', 'TERRACE', 'GARDEN'))
  WHERE room_types && ARRAY['ENTRANCE', 'TERRACE', 'GARDEN']::"RoomType"[];

-- Step 3: rebuild "RoomType" (columns: categories.room_types[] with a default, home_spaces.room_type).
ALTER TABLE categories ALTER COLUMN room_types DROP DEFAULT;
ALTER TYPE "RoomType" RENAME TO "RoomType_p32m_old";
CREATE TYPE "RoomType" AS ENUM ('LIVING', 'DINING', 'KITCHEN', 'BEDROOM', 'KIDS', 'BATHROOM', 'WC', 'HALLWAY', 'STUDY', 'LAUNDRY',
  'OUTDOOR', 'OFFICE', 'RETAIL', 'HOSPITALITY', 'GYM', 'CLINIC', 'SCHOOL', 'WAREHOUSE');
ALTER TABLE categories ALTER COLUMN room_types TYPE "RoomType"[] USING (room_types::text[]::"RoomType"[]);
ALTER TABLE categories ALTER COLUMN room_types SET DEFAULT ARRAY[]::"RoomType"[];
ALTER TABLE home_spaces ALTER COLUMN room_type TYPE "RoomType" USING (room_type::text::"RoomType");
DROP TYPE "RoomType_p32m_old";

-- Step 4: rebuild "RoomSource" (rooms.source is its only column; no row holds ARKIT after Step 2).
ALTER TYPE "RoomSource" RENAME TO "RoomSource_p32m_old";
CREATE TYPE "RoomSource" AS ENUM ('CONFIGURATOR_RECT', 'CONFIGURATOR_POLYGON', 'TEMPLATE', 'CAPTURE');
ALTER TABLE rooms ALTER COLUMN source TYPE "RoomSource" USING (source::text::"RoomSource");
DROP TYPE "RoomSource_p32m_old";

-- Step 5: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261121120000_area_types';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261121120000_area_types' -> 0;
--         SELECT enum_range(NULL::"RoomType") has no ENTRANCE/TERRACE/GARDEN; SELECT enum_range(NULL::"RoomSource") has no ARKIT.
