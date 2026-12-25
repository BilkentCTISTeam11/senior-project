-- Reviewed manual rollback of 20261226130000_pro_v1_7b_project_renders (PRO-V1-7b). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run in ONE psql session, after a manual backup, on the target the owner
-- named, and only AFTER the API code that reads project renders has been rolled back. Drops the new table only; no existing table is
-- touched. Destroys the list of stored renders of every project. Their files (renders/ inside each project's folder under
-- presentations/ in the asset bucket) are not removed by this script; they still go when the project or the account is deleted.
-- Copies inside published presentations stay. To hide the feature without losing data, turn PROJECT_RENDERS_ENABLED off instead.
-- Before going back to an older API: it does not know project_renders in the list of tables that name files (isNamed), so the table
-- should be empty or the daily deletion of files paused.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS "project_renders";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261226130000_pro_v1_7b_project_renders';
COMMIT;
