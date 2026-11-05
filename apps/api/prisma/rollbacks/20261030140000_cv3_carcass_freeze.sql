-- Reviewed manual rollback of 20261030140000_cv3_carcass_freeze (CV3-02a). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup, on the target
-- the owner named, and only after the API code that relies on the freeze has been rolled back (the service keeps its own
-- check, so an older API simply loses the DB backstop). It changes no row.
-- Run it BEFORE 20261030120000_cv3_config_templates.sql when both are rolled back: that one drops config_lines, which
-- would take the trigger along but leave this function and this migration recorded.

BEGIN;
DROP TRIGGER "config_lines_carcass_guard_trg" ON "config_lines";
DROP FUNCTION "config_lines_carcass_guard"();
DELETE FROM _prisma_migrations WHERE migration_name = '20261030140000_cv3_carcass_freeze';
COMMIT;

-- Verify:
--   SELECT count(*) FROM pg_trigger WHERE tgname = 'config_lines_carcass_guard_trg';                      -> 0
--   SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261030140000_cv3_carcass_freeze';  -> 0
