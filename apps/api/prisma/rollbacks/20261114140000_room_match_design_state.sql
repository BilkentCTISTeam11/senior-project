-- Reviewed manual rollback of 20261114140000_room_match_design_state (M9-4 P1c). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup, on the target the owner named,
-- and only AFTER the API code that writes this table has been rolled back.
-- The table holds review state and apply claims of the matcher's proposals only (derived UI state, no design or room data).
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "room_match_design_state";
-- The migration record is removed by hand, so a later deploy can apply the migration again:
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261114140000_room_match_design_state';
COMMIT;
