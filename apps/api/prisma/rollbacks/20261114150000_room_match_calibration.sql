-- Reviewed manual rollback of 20261114150000_room_match_calibration (M9-4 P1d). NOT a Prisma migration: it lives outside prisma/migrations and is never
-- applied automatically. Run it in ONE psql session, after a manual backup, on the target the owner named, and only AFTER the API code that writes these
-- tables has been rolled back. The tables hold the owner's calibration labels (derived ids and scores) and threshold records only.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "room_match_threshold_configs";
DROP TABLE IF EXISTS "room_match_calibration_labels";
-- The migration record is removed by hand, so a later deploy can apply the migration again:
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261114150000_room_match_calibration';
COMMIT;
